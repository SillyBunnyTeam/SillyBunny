---
name: sb-world-info
description: Change or debug SillyBunny's World Info, also called lorebooks - entry activation, keys, scan depth, recursion, budget, inclusion groups, timed effects, positions, character filters, entry fields, import and export, embedded character books, Conversation mode scans, and the World Info editor. Not for writing lore content or Lexicon entries.
---

# World Info

SillyBunny shares the World Info engine with SillyTavern and has its own editor. Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [.agents/sillytavern-skills/st-world-info/SKILL.md](../../sillytavern-skills/st-world-info/SKILL.md): where the engine's parts are, how an entry reaches the prompt, scale, entry fields and extension events. Its test paths are SillyTavern's layout; `sb-testing` names ours.
2. [SillyTavern's World Info page](https://docs.sillytavern.app/usage/core-concepts/worldinfo/) for the behaviour that users see.
3. [AGENTS.md § Hard rules](../../../AGENTS.md#hard-rules): saved books, cards and settings of SillyTavern keep working.
4. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then [Settings, stored keys and boot-time state](../../../docs/lessons/settings-and-stored-state.md) for `public/scripts/world-info.js`, and [Lists, row handlers and editors](../../../docs/lessons/lists-and-editors.md) for the editor.
5. The ledger entries for the files that you change: search [docs/UPSTREAM-TOUCH-LEDGER.md](../../../docs/UPSTREAM-TOUCH-LEDGER.md) for each path. The main differences from `st-world-info`:
   - [character filters in the upstream array format](../../../docs/UPSTREAM-TOUCH-LEDGER.md#world-info-character-filters-use-the-upstream-array-format);
   - [the scan target for Conversation lorebooks](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsworld-infojs---scan-target-for-conversation-lorebooks);
   - [World Info files in the shell](../../../docs/UPSTREAM-TOUCH-LEDGER.md#world-info-files---shell-integration-and-safe-persistence);
   - [timed effects, saves and cache bounds](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsworld-infojs---timed-effects-isolation-xss-hardening-saveeditorunload-reliability-and-cache-bounds);
   - [card records of imported lorebooks](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsworld-infojs-and-srcendpointscharactersjs---card-records-of-imported-lorebooks).
6. For the editor's interface: [docs/DESIGN.md § List → Split Editor](../../../docs/DESIGN.md#list--split-editor), `sb-ui` and `sb-ui-text`.
7. For what Conversation mode reads of a lorebook: [docs/LEXICON.md § How it is built](../../../docs/LEXICON.md#how-it-is-built).

## Steps

1. Find the part in `st-world-info` (Read 1) and its ledger entry (Read 5).
2. Put new logic in a SillyBunny module (`sillybunny-world-info-*` files, `world-info-scan-*.js`), and mark and record each change to an upstream-origin file (Read 3).
3. Check the change in all modes ([docs/CONTRIBUTING.md § Code Rules](../../../docs/CONTRIBUTING.md#code-rules)), and against the lessons (Read 4).
4. Test it as `st-world-info` § Check and `sb-testing` say.
5. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish).
