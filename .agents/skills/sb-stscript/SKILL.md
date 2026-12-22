---
name: sb-stscript
description: Add or change SillyBunny's slash commands, or work on STscript syntax, pipes, closures, variables, autocomplete and Quick Replies. Use when registering a command in core or an extension, changing what a command returns, or fixing the script parser or its errors. Not for macros.
---

# Slash Commands and STscript

SillyBunny shares slash commands and the STscript parser with SillyTavern. Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [.agents/sillytavern-skills/st-stscript/SKILL.md](../../sillytavern-skills/st-stscript/SKILL.md): the files, adding a command, the rules for results and arguments, keeping scripts working, and the syntax.
2. [SillyTavern's STscript reference](https://docs.sillytavern.app/usage/st-script/).
3. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then [Parser errors carry the script text](../../../docs/lessons/prompt-macros-and-caching.md#parser-errors-carry-the-script-text) and [Upstream slash commands and the explicit-save editor draft](../../../docs/lessons/upstream-adapters-and-extensions.md#upstream-slash-commands-and-the-explicit-save-editor-draft).
4. The ledger entries for the files that you change: search [docs/UPSTREAM-TOUCH-LEDGER.md](../../../docs/UPSTREAM-TOUCH-LEDGER.md) for each path. The main differences from `st-stscript`:
   - [STscript parser fixes](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsslash-commandsslashcommandparserjs-and-publicscriptsslash-commandsslashcommandparsererrorjs---stscript-parser-fixes);
   - [STscript parsing in one pass](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsslash-commandsslashcommandparserjs-and-publicscriptsautocompletemacroautocompletejs---on-stscript-parsing-and-macroautocomplete-parse-gate);
   - [group member slash commands](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsgroup-chatsjs-and-publicscriptsslash-commandsjs---group-member-slash-commands);
   - [`/model` for more sources](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsslash-commandsjs---model-for-azure-openai-gemini-interactions-and-koboldcpp);
   - [Temporary Chat write seams](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptjs-publicscriptsstatsjs-publicscriptsslash-commandsjs-publicscriptspower-userjs-publicscriptswelcome-screenjs-publicscriptsbookmarksjs-and-publicscriptsextensionsvectorsindexjs---temporary-chat-write-seams).
5. [AGENTS.md § Hard rules](../../../AGENTS.md#hard-rules): commands, arguments and results stay compatible with SillyTavern's scripts and Quick Replies.
6. Command help and argument descriptions are visible text: `sb-ui-text`.

## Steps

1. Find the command or the parser part in `st-stscript` (Read 1) and its ledger entry (Read 4).
2. Put new logic in a SillyBunny module, and mark and record each change to an upstream-origin file ([docs/CONTRIBUTING.md § Code Rules](../../../docs/CONTRIBUTING.md#code-rules)).
3. Check the change against the lessons (Read 3).
4. Test it as `st-stscript` § Check and `sb-testing` say.
5. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish).
