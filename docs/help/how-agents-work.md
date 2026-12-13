---
description: Learn what an agent is, when it runs, and how inline agents and companions differ
---

An *agent* is a saved prompt that runs alongside a reply. To explain: where a preset shapes the reply itself, an agent does a separate job around it. It can prepare something before your model writes, rewrite the reply afterwards, or write a note of its own. Agents are a SillyBunny feature, and we built them for Roleplay.

## How It Works

Each agent runs before the reply, after the reply, or both. You'll meet two types:

| Type | What it does |
|---|---|
| Inline agent | Changes the prompt before the reply, or changes the reply after your model writes it. You see the result inside the message. |
| Companion | Makes a separate request after the reply and writes a note. It never changes the reply. |

Agents come in six categories:

- A **Tracker** follows something through your story, such as time or relationships.
- A **Randomizer** throws a surprise into a scene.
- A **Content** agent adds or rewrites text.
- A **Tool** agent, such as Pathfinder, works with your data in the background.
- A **Companion** writes notes.
- **Custom** covers everything else.

SillyBunny includes more than 80 templates to get you started, so feel free to explore!

**Order** on each agent decides which agent runs first. Agents can run one after another, or all at the same time. Running them together is faster, but be mindful that you can hit the rate limit of your provider.

Please keep in mind that every agent you turn on adds requests to each reply. This takes more time and, with an online service, more money. As a tip: you can give your agents a cheaper model than your main one through a connection profile.

Note that companions only work in Roleplay. In Conversation, you'll see **Companions Unavailable**.

## Where to Find It

Open **Backend ▸ Agents**. The notes of your companions show in the **Companion Panel**, next to the chat.
