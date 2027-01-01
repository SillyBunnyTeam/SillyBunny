---
name: sb-generation
description: Change how SillyBunny builds prompts and talks to model APIs - Generate(), the Prompt Manager, context and instruct templates, presets, Connection Profiles, Chat Completion and Text Completion settings, sampler and parameter rules, Additional Parameters, model lists, streaming, reasoning, tool calls, prompt converters, prompt caching and provider requests. Use for core generation code, and to add or change a provider.
---

# Generation and API Connections

SillyBunny shares this code with SillyTavern. Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [.agents/sillytavern-skills/st-generation/SKILL.md](../../sillytavern-skills/st-generation/SKILL.md): the path of a message, `Generate()`, settings, models, reasoning, streaming and tools in SillyTavern. Its links to SillyTavern's `AGENTS.md` files and to `st-testing` name files that SillyBunny does not ship; read [AGENTS.md](../../../AGENTS.md) and `sb-testing` instead.
2. [AGENTS.md § Hard rules](../../../AGENTS.md#hard-rules) and [docs/CONTRIBUTING.md § Code Rules](../../../docs/CONTRIBUTING.md#code-rules): SillyBunny code in its own files, the `SillyBunny:` marker, Bun and Node.js, upstream data.
3. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then:
   - [Generation events, response length and streaming](../../../docs/lessons/generation-and-streaming.md);
   - [Provider connections and requests](../../../docs/lessons/provider-connections.md);
   - [Prompt assembly, macros and prompt caching](../../../docs/lessons/prompt-macros-and-caching.md);
   - [Chat saves, temporary chats and server-written replies](../../../docs/lessons/chat-saves-and-server-replies.md).
4. For server routes and provider addresses: [docs/SECURITY.md § Agent Guidance](../../../docs/SECURITY.md#agent-guidance) and [Accounts, security boundaries and credentials](../../../docs/lessons/security-accounts-and-credentials.md).
5. The ledger entries for the files that you change: search [docs/UPSTREAM-TOUCH-LEDGER.md](../../../docs/UPSTREAM-TOUCH-LEDGER.md) for each path. The main differences from `st-generation`:
   - [generation lifecycle](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptjs---generation-lifecycle);
   - [server-owned chat generations](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptjs-publicscriptsgroup-chatsjs-publicscriptsreasoningjs-and-srcendpointschatsjs---server-owned-chat-generations);
   - [Send over model rules and the Custom exclusion scope](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsopenaijs-and-srcendpointsbackendschat-completionsjs---send-over-model-rules-custom-exclusion-scope-and-wire-reasoning-effort);
   - [Custom endpoint profile Additional Parameters](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsopenaijs-publicscriptsextensionssharedjs-and-publicindexhtml---custom-endpoint-profile-additional-parameters) and [Exclude Body Parameters](../../../docs/UPSTREAM-TOUCH-LEDGER.md#srcutiljs-srcadditional-parametersjs---exclude-body-parameters-as-a-plain-list);
   - [request controls on Custom](../../../docs/UPSTREAM-TOUCH-LEDGER.md#srcendpointsbackendschat-completionsjs---request-controls-of-in-chat-agent-and-story-mode-requests-on-custom);
   - [Gemini long decode](../../../docs/UPSTREAM-TOUCH-LEDGER.md#srcendpointsbackendschat-completionsjs---gemini-long-decode);
   - [prompt cache markers](../../../docs/UPSTREAM-TOUCH-LEDGER.md#srcprompt-convertersjs-srcendpointsbackendschat-completionsjs-publicscriptsopenaijs-publicstylecss-and-publicindexhtml---prompt-cache-markers-routing-keys-and-the-server-request-settings);
   - [provider request errors](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptjs-publicscriptsopenaijs-publicscriptstextgen-settingsjs-publicscriptskai-settingsjs-publicscriptsnai-settingsjs-publicscriptshordejs-publicscriptscustom-requestjs-srcutiljs-srcendpointsbackendschat-completionsjs-srcendpointsbackendstext-completionsjs-srcendpointsanthropicjs-and-srcendpointsgooglejs---provider-request-errors);
   - Connection Profiles: [Undo after Update and kept profile values](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsextensionsconnection-managerindexjs-and-publicscriptspower-userjs---undo-after-update-unsaved-changes-guards-and-kept-profile-values), [profile switch and reload](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsextensionsconnection-managerindexjs-and-publicscriptsstreaming-displayjs---profile-switch-reload-delete-and-genstream-race-hardening).
6. For in-chat agents and Conversation mode, which also generate: [docs/PRODUCT.md § Program Structure](../../../docs/PRODUCT.md#program-structure).
7. For a setting that users see: `sb-ui-text`, and [docs/LEXICON.md § When to update it](../../../docs/LEXICON.md#when-to-update-it).

`st-generation` sends new named providers to extensions. That is SillyTavern's review policy; for SillyBunny, follow [docs/CONTRIBUTING.md § Code Rules](../../../docs/CONTRIBUTING.md#code-rules).

## Steps

1. Find the code path in `st-generation` (Read 1), and the ledger entry of each upstream-origin file on it (Read 5).
2. Put new logic in a SillyBunny module, and mark and record each change to an upstream-origin file (Read 2).
3. Check the change against the lessons (Read 3) and, for requests, against Read 4.
4. Test it as `st-generation` § Check and `sb-testing` say, and run the golden prompts as [Prompt sections that change without an error](../../../docs/lessons/prompt-macros-and-caching.md#prompt-sections-that-change-without-an-error) says.
5. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish).
