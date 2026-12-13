---
description: Replies do not match my character's description or personality. How do I fix it?
---

When replies do not match your character, your model usually did not get the card, or other instructions were stronger than the card.

## Possible Causes

- Your preset has the prompts for the character card turned off.
- Your context size is small, and a long chat pushes the card out.
- Your agents add instructions that go against the card.
- You are in Conversation, which uses its own prompt instead of your Roleplay preset.

## Troubleshooting Steps

1. Check what SillyBunny actually sends. Open the **Extensions** menu of the message box, select **Inspect Prompts**, then send a message.
2. Open **Backend ▸ Editor**. Make sure that the prompts for the character, such as **Char Description**, are on.
3. Open **Backend ▸ Presets** and raise **Context Size (tokens)**, or start a new chat.
4. Open **Backend ▸ Agents** and turn off your agents, then try again.

> **Note:** **Prefer Char. Prompt** and **Prefer Char. Instructions** let the prompts of a card replace the prompts of your preset. You can find them in **Customize ▸ Messages ▸ Character Handling**.
