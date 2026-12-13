---
description: Learn what an agent is, when it runs, and how inline agents and companions differ
---

An *agent* is a saved prompt that runs alongside a reply. It can change the reply, or it can write a separate note about it.

## How It Works

Each agent runs before the reply, after the reply, or both. There are two types:

| Type | What it does |
|---|---|
| Inline agent | Changes the prompt before the reply, or changes the reply after your model writes it |
| Companion | Makes a separate request after the reply and writes a note. It does not change the reply. |

Agents come in six categories: **Tracker**, **Randomizer**, **Content**, **Tool**, **Companion**, and **Custom**. SillyBunny includes 67 templates to get you started.

**Order** on each agent decides which agent runs first. Agents can run one after another, or all at the same time. Running them at the same time is faster, but you can reach the rate limit of your provider.

Each agent that is on adds requests to each reply. This takes more time and, with an online service, more money.

Companions only work in Roleplay. In Conversation, you will see **Companions Unavailable**.

## Where to Find It

Open **Backend ▸ Agents**. The notes of your companions will show in the **Companion Panel**, next to the chat.
