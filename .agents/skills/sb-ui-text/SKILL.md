---
name: sb-ui-text
description: Write, change or review any text that a SillyBunny user sees, in core or in an extension - labels, buttons, tooltips, row titles and captions, placeholders, toasts, notifications, dialog text and responses, errors, slash command help and argument descriptions. Load it before you add even one string, also when the task does not mention text. Not for documentation, Help topics, code comments or prompts for a model.
---

# Interface Text

Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [AGENTS.md § Copy and docs](../../../AGENTS.md#copy-and-docs): who writes which text, and `TODO(copy)`.
2. [docs/DESIGN.md § 3. Typography](../../../docs/DESIGN.md#3-typography): The Capitalisation Rule and The Writing Style Rule.
3. The section of [docs/DESIGN.md § 8. Components](../../../docs/DESIGN.md#8-components) for the control that shows the text, for example [Buttons](../../../docs/DESIGN.md#buttons), [Tooltips](../../../docs/DESIGN.md#tooltips), [Toasts](../../../docs/DESIGN.md#toasts), [In-app notifications](../../../docs/DESIGN.md#in-app-notifications), [Dialogs](../../../docs/DESIGN.md#dialogs) or [Boxed Lists and Rows](../../../docs/DESIGN.md#boxed-lists-and-rows).
4. For a confirmation's responses: [docs/DIALOGS.md § Moving a Popup Caller to the Frame](../../../docs/DIALOGS.md#moving-a-popup-caller-to-the-frame) (`confirmVerb()`).
5. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then [Label, copy and button-form checks](../../../docs/lessons/copy-and-label-checks.md) and [Accessible names, roles and descriptions](../../../docs/lessons/accessible-names-and-roles.md).
6. [.agents/sillytavern-skills/st-ui-text/SKILL.md](../../sillytavern-skills/st-ui-text/SKILL.md): advice from SillyTavern, for its tables of wrong and right texts. Read 1 to 5 come first. The main differences:
   - New text ends without a period, including toast, error and command-help strings (DESIGN.md, The Writing Style Rule).
   - Capitalisation follows the role of the control (DESIGN.md, The Capitalisation Rule).
   - Every top-bar control has a tooltip, and controls in one container have all or none (DESIGN.md, Tooltips).
   - A reworded upstream string uses a new key; its old key stays in `public/locales/` (DESIGN.md, The Writing Style Rule; [Label, copy and button-form checks](../../../docs/lessons/copy-and-label-checks.md#locale-keys-of-upstream-strings)).

For how SillyTavern translates text (`data-i18n`, `t`, `public/locales/`), read [SillyTavern's i18n page](https://docs.sillytavern.app/for-contributors/i18n/).

## Steps

1. List every visible string that you add or change, with the place where it shows. Include strings in JavaScript, toasts, popups, errors and command help.
2. For each string, decide who writes it (Read 1 and The Writing Style Rule). Put `TODO(copy)` where the rules ask for the maintainer's text.
3. Pick the capitalisation by the role of the control (The Capitalisation Rule).
4. Word the rest by The Writing Style Rule and the component section (Read 2 and 3). Keep upstream strings and their keys as they are.
5. When a name that users see changes, update the Lexicon ([docs/LEXICON.md § When to update it](../../../docs/LEXICON.md#when-to-update-it)).
6. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish), and `npm run check:copy-placeholders`. Report the list from step 1 and every `TODO(copy)`.
