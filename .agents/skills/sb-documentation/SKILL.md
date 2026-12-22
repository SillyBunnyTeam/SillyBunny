---
name: sb-documentation
description: Update SillyBunny's records and documentation for a change - the Help handbook (docs/help/), the SillyBunny Lexicon, the touch ledger, lessons, the DeepWiki outline (.devin/wiki.json), the changelog and the README. Use when a change adds, renames, moves or removes something that users see or do, when a change reaches a recorded file, or when asked to write or check docs. Not for code comments or interface text.
---

# SillyBunny Documentation

Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [AGENTS.md § Copy and docs](../../../AGENTS.md#copy-and-docs): which files people write and which files agents write.
2. [docs/CONTRIBUTING.md § Records to Keep Current](../../../docs/CONTRIBUTING.md#records-to-keep-current): which record a change needs.
3. The document of each record that the change needs:
   - Help topics: [docs/HELP-GUIDE.md](../../../docs/HELP-GUIDE.md).
   - The Lexicon: [docs/LEXICON.md](../../../docs/LEXICON.md).
   - Lessons: [docs/LESSONS.md](../../../docs/LESSONS.md).
   - Upstream-origin files: [docs/UPSTREAM-TOUCH-LEDGER.md](../../../docs/UPSTREAM-TOUCH-LEDGER.md).
   - The changelog and release notes: [docs/RELEASE-PROCESS.md § Release Notes](../../../docs/RELEASE-PROCESS.md#release-notes).
   - The README and its mirror, and the composed files: [AGENTS.md § Hard rules](../../../AGENTS.md#hard-rules).
4. For a feature that SillyTavern already documents: [docs/HELP-GUIDE.md § Style Guide](../../../docs/HELP-GUIDE.md#style-guide), and [SillyTavern's documentation](https://docs.sillytavern.app/).

## Steps

1. List the records that the change reaches (Read 2, and [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish) items 7, 11, 12, 13 and 14).
2. Update each record that agents write, by its document.
3. For each human-written file, make only the mechanical edits. Put `TODO(copy)` where it needs new prose, or draft it only when the maintainer asks (Read 1).
4. For a Help topic, follow [docs/HELP-GUIDE.md § Adding a New Topic](../../../docs/HELP-GUIDE.md#adding-a-new-topic) and [Checking Your Topic](../../../docs/HELP-GUIDE.md#checking-your-topic). Run `npm run help:check`.
5. For the Lexicon, follow [docs/LEXICON.md § Making a Change](../../../docs/LEXICON.md#making-a-change) and run its tests.
6. For `.devin/wiki.json`, run `npm run test:unit -- unit/ci/devin-wiki-config.test.js` in `tests/`.
7. Report each record that you changed, each one that you left for the maintainer, and every `TODO(copy)`.
