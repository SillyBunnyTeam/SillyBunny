---
description: Replies do not follow the description or the personality of the character
---

When replies do not match the character, the model usually did not get the card, or other instructions were stronger.

## Possible Causes

- The preset has the prompts for the character card turned off.
- The context size is small, and a long chat pushes the card out.
- Agents add instructions that go against the card.
- You are in Conversation, which uses its own prompt and not your Roleplay preset.

## Troubleshooting Steps

1. Look at what SillyBunny sends. Open the **Extensions** menu of the message box, select **Inspect Prompts**, then send a message.
2. Open **Backend ▸ Editor**. Make sure that the prompts for the character, such as **Char Description**, are on.
3. Open **Backend ▸ Presets** and increase **Context Size (tokens)**, or start a new chat.
4. Open **Backend ▸ Agents** and turn off agents, then try again.

> **Note:** **Prefer Char. Prompt** and **Prefer Char. Instructions** let the prompts of a card replace the prompts of the preset. Find them in **Customize ▸ Messages ▸ Character Handling**.
