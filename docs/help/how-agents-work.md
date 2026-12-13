---
description: What an agent is, when it runs, and how inline agents and companions differ
---

An agent is a saved prompt that runs with a reply. It can change the reply, or it can write a separate note about it.

## How It Works

Each agent runs before the reply, after the reply, or both. There are two types:

| Type | What it does |
|---|---|
| Inline agent | Changes the prompt before the reply, or changes the reply after the model writes it |
| Companion | Makes a separate request after the reply and writes a note. It does not change the reply. |

Agents have six categories: **Tracker**, **Randomizer**, **Content**, **Tool**, **Companion** and **Custom**. SillyBunny includes 67 templates.

**Order** on each agent sets which agent runs first. Agents can run one after another, or at the same time. Agents that run at the same time are faster, but they can reach the rate limit of a provider.

Each agent that is on adds requests to each reply. This uses more time and, with a hosted service, more money.

Companions work only in Roleplay. In Conversation, you see **Companions Unavailable**.

## Where to Find It

Open **Backend ▸ Agents**. The notes of companions show in the **Companion Panel** next to the chat.
