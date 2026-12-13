# Writing Help Topics

This guide is for the people who write the text of SillyBunny's Help window. Read it before you take a topic.

## What Help Is

Help is a window in SillyBunny. A user opens it with <kbd>F1</kbd> or from the Home menu. It has 12 sections. Each section has topics. A topic explains one task, one idea or one problem.

The text of each topic is in one Markdown file: `docs/help/<topic-id>.md`. You edit only these files. A script makes the files that the program shows.

Help follows GNOME Help. If you are not sure how a page should look, read a page of GNOME Help: <https://help.gnome.org/>.

## Take a Topic

1. Read the brief for the section of your topic. The brief gives the facts to cover, the path in the program and the related topics.
2. Tell the maintainer which topic you take, so that two people do not write the same topic.
3. Open SillyBunny and do the task yourself. Write what you see, not what you remember.

The four Featured Topics come first: `connect-to-a-model`, `choose-a-preset`, `add-a-character` and `start-a-chat`.

## The Four Topic Types

Each topic has a type. The type sets the headings of the file. The file already has these headings. Do not add other headings. Delete a heading if it has no content.

| Type | What it is for | Title | Headings, in this order |
|---|---|---|---|
| Task | One procedure | A command: "Connect to a Model" | Before You Start, Steps, Troubleshooting |
| Concept | One idea that the user must know | "How … Works" or a noun | How It Works, Where to Find It |
| Problem | One thing that went wrong | The symptom: "Replies Repeat" | Possible Causes, Troubleshooting Steps |
| Reference | Facts to look up, such as a list or a table | A noun | Your own headings |

Every type starts with one paragraph that has no heading. This paragraph says what the topic is about.

The title and the type are not in your file. Tell the maintainer if you think that a title or a type is wrong.

## The File

A new file looks like this. `TODO(copy)` marks text that is not written yet.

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

- **description** is one line. It shows under the title in lists and in search results. Search also reads it, so use the words that a user would type.
- Replace every `TODO(copy)`. Do not keep `TODO(copy)` in a part that you wrote.
- You can leave a part as `TODO(copy)` and come back to it later.

## What You Can Write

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

A list can have one nested level.

You cannot use: images, other HTML, other heading levels, code blocks, or links to other Help topics. The **See Also** list under each topic links the related topics. Tell the maintainer if a topic needs a different See Also list.

## Words and Style

- **Voice.** Write in a neutral voice. Do not write as Reisen, Tewi or another character.
- **Names.** Write each name exactly as the program shows it. Copy it from the program, with its capital letters.
- **Spelling.** Use British English, as the program does ("colour", "organise").
- **Features from SillyTavern.** SillyTavern already documents many features. For these, write a short text and link to the SillyTavern page. Write more for an important task, such as connecting a model.
- **No screenshots.** Screenshots become wrong when the program changes.
- **No abbreviations of Latin words.** Do not write "e.g.", "i.e.", "etc." or "vs.". Write "for example", "that is", "and others" or "against".
- **No three periods.** Write "…" if you must show text that continues.

### Simplified Technical English

Write in Simplified Technical English (ASD-STE100) where you can. It is a guideline, not a strict rule. Some topics need more than it permits.

| Rule | Limit | ASD-STE100 rule |
|---|---|---|
| A sentence in a procedure (Steps) | 20 words at most | 5.1 |
| A sentence in a note in a procedure | 25 words at most | 5.5 |
| A descriptive sentence | 25 words at most | 6.3 |
| A paragraph | Six sentences at most | 6.6 |

Some more rules from the standard:

- Write one instruction in each sentence.
- Write instructions as commands: "Select **Connect**."
- If there is a condition, put it first: "If the list is empty, select **Refresh**."
- Use the active voice.
- Do not use contractions such as "don't". Write "do not".
- Do not use semicolons.

Text in parentheses counts as one word. A word with hyphens counts as one word. A name in bold, a key and typed text also count as one word each.

The standard is free from ASD: <https://www.asd-ste100.org/>.

## Check Your Topic

Run these commands in the root folder of SillyBunny:

| Command | What it does |
|---|---|
| `npm run help:sync` | Makes the files that the program shows from your file. Run it after each change. |
| `npm run help:check` | Finds errors: markup that is not permitted, wrong headings, "e.g." and others. Fix each error that it shows. |
| `npm run help:report` | Shows long sentences and long paragraphs. This is for your information. It does not stop your work. |

Then open SillyBunny, press <kbd>F1</kbd> and read your topic in the Help window. Make the window narrow to see it as a phone shows it.

## Send Your Text

Do one of these:

- **Edit on the branch.** Edit your file on the Help branch, run `npm run help:sync`, and commit the Markdown file and the files that the script changed together.
- **Send the text.** Send the text to the maintainer. The maintainer puts it in the file. Nobody changes your words.

## The Review

Each topic gets a review before it is complete. The review gives a list of findings. Each finding gives the rule, the sentence and the reason. The reviewer does not rewrite your text. A wrong path or a wrong name in the program is always a finding.

## Add a New Topic

This part is for developers.

1. Add the topic to `public/scripts/sillybunny-help/help-model.js`: its id, its type, its See Also list and its open-page target, if it has one.
2. Add its title to `public/scripts/sillybunny-help/topics.js`.
3. Run `npm run help:scaffold`. This makes `docs/help/<topic-id>.md` with the headings of its type.
4. Run `npm run help:sync`.
5. Add the topic id to `extensions.sb_topic` of an entry in the SillyBunny Lexicon (`docs/LEXICON.md`).

A section of seven topics or fewer shows one list. Do not give it groups. A section of more than seven topics shows group headings.

When a section gets its eighth topic, add `groups` to its entry in `help-model.js`. Add the title of each group to `topics.js`. Make the groups by subject or by kind. Put at least two topics in each group. Put each topic in one group only. `npm run help:check` finds a section that breaks this rule.

`npm run help:check` and the unit tests find a step that you did not do.
