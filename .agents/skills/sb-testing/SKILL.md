---
name: sb-testing
description: Write, run or fix SillyBunny's automated tests - Jest unit tests in tests/unit/ and Playwright browser specs in tests/e2e/. Use when adding a regression test, choosing the kind of test or its folder, starting the test servers, booting the app in a spec, or reading what CI runs. Not for a change to text or documentation only.
---

# Testing SillyBunny

Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [docs/TESTING.md](../../../docs/TESTING.md): the kinds of tests, the layout, the helpers, the commands and what CI runs.
2. [AGENTS.md § Commands](../../../AGENTS.md#commands) and [docs/CONTRIBUTING.md § Checks Before You Open It](../../../docs/CONTRIBUTING.md#checks-before-you-open-it).
3. [docs/LESSONS.md § When You Write or Change a Test](../../../docs/LESSONS.md#when-you-write-or-change-a-test), then the lesson files for the helpers that you use.
4. For a dialog, a menu or a sheet: [docs/DIALOGS.md § Testing Checklist](../../../docs/DIALOGS.md#testing-checklist).
5. For a Lexicon change: [docs/LEXICON.md § Tests](../../../docs/LEXICON.md#tests).

## Steps

1. Choose the kind of test and its folder ([Kinds of Tests](../../../docs/TESTING.md#kinds-of-tests)).
2. Write it with the shared helpers ([Write a Unit Test](../../../docs/TESTING.md#write-a-unit-test) or [Write a Browser Spec](../../../docs/TESTING.md#write-a-browser-spec)).
3. Prove that it fails without the change ([Prove the Test](../../../docs/TESTING.md#prove-the-test)).
4. Run it, then the checks that apply ([Run the Tests](../../../docs/TESTING.md#run-the-tests), Read 2).
5. Report the commands that you ran and their results, and what you did not run ([AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish)).
