---
name: sb-macros
description: Work with SillyBunny's macros, the {{...}} placeholders in prompts, cards and scripts. Use when registering a macro from an extension, fixing a macro bug, passing one-off placeholders to a prompt, or changing the macro engine, its whitespace markers, its caches, autocomplete or the legacy macro code. Not for Handlebars templates or STscript commands.
---

# Macros

SillyBunny shares the macro engine with SillyTavern. Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [.agents/sillytavern-skills/st-macros/SKILL.md](../../sillytavern-skills/st-macros/SKILL.md): how the engine works, its files, registering a macro, and fixing a bug in core.
2. [SillyTavern's macro page](https://docs.sillytavern.app/usage/core-concepts/macros/) for the syntax.
3. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then [Prompt assembly, macros and prompt caching](../../../docs/lessons/prompt-macros-and-caching.md), above all [Trims in the macro engine](../../../docs/lessons/prompt-macros-and-caching.md#trims-in-the-macro-engine).
4. The ledger entries for the files that you change: search [docs/UPSTREAM-TOUCH-LEDGER.md](../../../docs/UPSTREAM-TOUCH-LEDGER.md) for each path. The main differences from `st-macros`:
   - [macro whitespace markers](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsmacrosenginemacroenginejs-publicscriptsmacrosenginemacrocstwalkerjs-publicscriptsmacrosenginemacroregistryjs-and-publicscriptsmacrosdefinitionscore-macrosjs---macro-whitespace-markers);
   - [macro and World Info fast paths](../../../docs/UPSTREAM-TOUCH-LEDGER.md#srcendpointschatsjs-srcendpointscharactersjs-publicscriptjs-publicscriptsitemized-promptsjs-publicscriptsmacrosenginemacroenginejs-publicscriptsworld-infojs-publicscriptsbackgroundsjs-and-publicscriptstokenizersjs---chat-oom-guards-bounded-session-caches-and-macrowi-fast-paths);
   - [macro and template caching](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsworld-infojs-publicscriptsopenaijs-publicscriptjs-publicscriptsitemized-promptsjs-publicscriptsmacrosenginemacroenginejs-publicscriptsmacrosdefinitionscore-macrosjs-and-publicscriptspower-userjs---client-ttft-tokenization-pre-send-waterfall-and-macrotemplate-caching);
   - [the macro specs of `tests/frontend/`](../../../docs/UPSTREAM-TOUCH-LEDGER.md#testsfrontendmacroenginee2ejs-macrolexere2ejs-macroparsere2ejs-macroregistrye2ejs-macroslashcommandse2ejs-and-macrostorystringe2ejs---one-booted-page-per-worker).
5. [AGENTS.md § Hard rules](../../../AGENTS.md#hard-rules): the results of existing macros stay the same for SillyTavern's cards and presets.
6. Macro descriptions and argument help are visible text: `sb-ui-text`.

## Steps

1. Find the layer in `st-macros` (Read 1) and its ledger entry (Read 4).
2. Check the change against the lessons (Read 3).
3. Test it as `st-macros` § Fixing a bug in core and `sb-testing` say.
4. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish).
