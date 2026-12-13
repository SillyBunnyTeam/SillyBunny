---
description: Learn what an in-chat agent is, when it runs, and how inline agents and companions differ
---

An *agent* is a saved prompt that runs alongside a reply. As a primer: while a preset shapes the reply itself, an agent executes a different job separate from the main reply. It can prepare something before your main model writes, rewrite the reply afterwards, or run alongside the main response. Agents are a SillyBunny exclusive feature not found in SillyTavern. Please note that they are primarily designed for *Roleplay* mode.

## How It Works

Each agent either runs before the reply, after the reply, or alongside the reply. You'll meet two types:

| Type | What it does |
|---|---|
| Inline agent | Changes the prompt before the reply, or changes the reply after your model writes it. You see the result inside the message. |
| Companion | Makes a separate request after the reply and writes a note. It never changes the main reply itself. |

Agents come in six categories:

- A **Tracker** keeps track of something in your story, such as time or relationships.
- A **Randomizer** throws a random surprise into a scene.
- A **Content** agent adds to or rewrites the main text output.
- A **Tool** agent, such as Pathfinder, works with your data in the background.
- A **Companion** writes notes.
- **Custom** covers everything else.

SillyBunny includes more than 80 templates to give you ideas on what to write, so feel free to explore!

**Order** on each agent decides which agent runs first. Agents can run one after another, or all at the same time. Running them in parallel is faster, but be mindful of your provider's rate and usage limits.

Please keep in mind that every agent you turn on adds additional requests to each reply by design. This makes responses take more time, and requires more compute and spending. As a tip: you can give your agents a cheaper model than your main one through a separate connection profile to balance your compute needs.

Note that companions only work in Roleplay for the time being. In Conversation, you'll see **Companions Unavailable**.

Agents are considered a **work in progress** feature, and are highly subject to change and improvement over time. Consider the current implementation as just the beginning, and we hope you look forward to our future, more ambitious ideas with agentic workflows!

## Where to Find It

Open **Backend ▸ Agents**. Your companions' notes show in the **Companion Panel**, next to the chat.
