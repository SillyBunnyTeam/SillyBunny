# Writing Help Topics

This guide is for anyone who wants to write a Help Topic inside SillyBunny's Help handbook. Read this before you start writing a topic.

## What Help Is

Our Help handbook is primarily used for intermediary advice and documentation, separate from our external documentation on [DeepWiki](https://deepwiki.com/SillyBunnyTeam/SillyBunny), which is much more intricate and covers topics in extensive detail. A user can open up the Help window with <kbd>F1</kbd> or from the Home menu. Each section has a few relevant topics: each topic typically explains one task, one idea or one problem.

The text of each topic is stored in an individual Markdown file: `docs/help/<topic-id>.md`. You only need to edit these files to make changes: our bundled scripts automatically convert these files into proper formatting inside SillyBunny.

We follow GNOME Help for our Help handbook's design. If you are not sure how a page should look, read up on GNOME Help's design: <https://help.gnome.org/>.

## Writing A New Topic

Disclaimer: AI can be used to write Help Topics, but the final draft *must* be fact-checked, vetted, and edited by a human before submission. AI prose is hostile towards user-friendly and readable documentation and requires a lot of handholding. Understand this before writing a topic.

1. Read the provided brief for the section of your topic, if applicable. The brief gives facts to cover, the path in the program and the related topics.
2. Tell a maintainer you want to write a specific topic or make edits to an existing one. You can write up anything that's missing or correct any existing information for us.
3. Create or open a relevant .md file, and write up your topic. Write what you see, not what you remember.
4. Ask a maintainer to update the script file to show your new topic, or do it yourself.
5. Open a PR for this new topic, under the `docs:` prefix.

## The Four Topic Types

Each topic has a type, and the type decides which headings the file uses. A new file already comes with the right headings, so you do not need to add any yourself. If a heading has nothing under it, delete the heading.

| Type | What it is for | Title | Headings, in this order |
|---|---|---|---|
| Task | One procedure | A command: "Connect to a Model" | Before You Start, Steps, Troubleshooting |
| Concept | One idea that the user must know | "How … Works" or a noun | How It Works, Where to Find It |
| Problem | One thing that went wrong | The symptom: "Replies Repeat" | Possible Causes, Troubleshooting Steps |
| Reference | Facts to look up, such as a list or a table | A noun | Your own headings |

Every type starts with an opening paragraph that has no heading. Use it to tell the reader what the topic is about, and why they would want it.

Note that the title and the type are not stored in your file. If you think that a title or a type is wrong, tell a maintainer.

## The File

A new file typically looks like this. `TODO(copy)` marks any text that is not written yet.

```markdown
---
description: TODO(copy)
---

TODO(copy)

## Before You Start

TODO(copy)

## Steps

1. TODO(copy)

## Troubleshooting

TODO(copy)
```

- **description** is a single line. It shows under the title in lists and in search results. Search reads it too, so use the words that a user would type.
- Replace every `TODO(copy)` in the parts that you write.
- If you are not ready to write a part yet, you can leave it as `TODO(copy)` and come back to it later.

## Formatting Ideas

| To write | Use | Example |
|---|---|---|
| A name that the user sees in the program | Bold | `**Connect**` |
| A term that you explain | Italic | `*Character Card*` |
| A path in the program | Bold, with ▸ between the steps | `**Backend ▸ Connections**` |
| Text that the user types | Code | `` `/help hotkeys` `` |
| A key | `<kbd>`, one key in each | `<kbd>Ctrl</kbd>+<kbd>F</kbd>` |
| Steps | A numbered list under **Steps** | `1. Open **Backend ▸ Connections**.` |
| A list that is not steps | A bulleted list | `- KoboldCpp` |
| A note | A block quote that starts with `**Note:**`, under a heading | `> **Note:** This sends a real request.` |
| A table | A Markdown table | |
| A link to a web page | A link that starts with `https://` | `[SillyTavern documentation](https://docs.sillytavern.app/)` |

A list can have, at most, one nested level.

You cannot use images, other HTML, other heading levels, code blocks, or links to other Help topics - this is to help reduce clutter and back and forth navigation. The **See Also** list under each topic links any related topics.

## Style Guide

- **Voice.** Use Simplified Technical English in a warm and encouraging tone. Do not write as Reisen, Tewi or another character.
- **Names.** Write each name exactly as the program shows it. Copy it from the program, with its capital letters.
- **Spelling.** Use British English, as the program does ("colour", "organise").
- **Verbosity.** Say more with less. You should only write as much information as is necessary for a topic, while not leaving out any important details or information.
- **Features from SillyTavern.** SillyTavern already documents many features. For these, write a short text and link to the SillyTavern page.
- **No screenshots.** Screenshots easily become outdated with new updates.
- **No abbreviations of Latin words.** Do not write "e.g.", "i.e.", "etc." or "vs.". Write "for example", "that is", "and others" or "against".
- **No three periods.** Write "…" if you must show text that continues.

### Simplified Technical English

We write in Simplified Technical English (ASD-STE100) where we can. Treat it as a guideline rather than a strict rule: a friendly, clear topic matters more than a perfect score, and some topics need more than the standard permits.

| Rule | Limit | ASD-STE100 rule |
|---|---|---|
| A sentence in a procedure (Steps) | 20 words at most | 5.1 |
| A sentence in a note in a procedure | 25 words at most | 5.5 |
| A descriptive sentence | 25 words at most | 6.3 |
| A paragraph | Six sentences at most | 6.6 |

A few more rules from the standard that are worth keeping in mind:

- Write one instruction in each sentence.
- Write instructions as commands: "Select **Connect**."
- If there is a condition, put it first: "If the list is empty, select **Refresh**."
- Use the active voice.

For the word counts, text in parentheses counts as one word, and so does a word with hyphens. A name in bold, a key and typed text also count as one word each.

You can read the standard for free from ASD: <https://www.asd-ste100.org/>.

## Checking Your Topic

Once you have written your topic, run these commands in the root folder of SillyBunny:

| Command | What it does |
|---|---|
| `npm run help:sync` | Converts your file into the files that SillyBunny shows. Run it after each change. |
| `npm run help:check` | Finds errors, such as formatting that is not allowed, wrong headings, or "e.g.". You need to fix each error that it shows. |
| `npm run help:report` | Shows long sentences and long paragraphs. This is only advice, and it does not stop your work. |

Then open SillyBunny, press <kbd>F1</kbd> and read your topic in the Help window. We also suggest making the window narrow, so that you can see your topic the way a phone shows it.

## Sending Your Topic

You can send us your topic in one of two ways:

- **Open a PR.** Edit your file, run `npm run help:sync`, and commit the Markdown file together with the files that the script changed. Then open a PR under the `docs:` prefix.
- **Send the text.** If you are not comfortable with Git, send your text to a maintainer. The maintainer can add it to the file for you.

## The Review

A maintainer reviews each topic before it goes into SillyBunny. The maintainer checks every path and every name against the program, so a wrong path or a wrong name always comes back to you. The maintainer may also edit your text, so that it matches the style of the other topics.

## Adding a New Topic

This part is for maintainers and developers. It covers the script files that step 4 of **Writing a new Topic** mentions.

1. Add the topic to `public/scripts/sillybunny-help/help-model.js`: its id, its type, its See Also list and its open-page target, if it has one.
2. Add its title to `public/scripts/sillybunny-help/topics.js`.
3. Run `npm run help:scaffold`. This creates `docs/help/<topic-id>.md` with the headings of its type.
4. Run `npm run help:sync`.
5. Add the topic id to `extensions.sb_topic` of an entry in the SillyBunny Lexicon (`docs/LEXICON.md`).

A section with seven topics or fewer shows a single list, so do not give it groups. A section with more than seven topics shows group headings instead.

When a section gets its eighth topic, add `groups` to its entry in `help-model.js`, and add the title of each group to `topics.js`. Sort the topics into groups by subject or by kind. Each group needs at least two topics, and each topic belongs in one group only. `npm run help:check` tells you when a section breaks this rule.

If you miss a step, `npm run help:check` and the unit tests will point it out.
