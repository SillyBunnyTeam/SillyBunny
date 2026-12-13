---
description: Replies do not match my character's description or personality. How do I fix it?
---

If you notice that replies don't match your character, your model most likely never received the card, or other instructions spoke louder than the card. Before you rewrite the character, we suggest looking at what SillyBunny actually sends. The prompt should show you the cause.

## Possible Causes

- Your preset has the prompts for the character card turned off.
- You set a small context size, and a long chat pushes the card out.
- Your agents add instructions that contradict the card.
- You're in Conversation, which uses its own prompt instead of your Roleplay preset.

## Troubleshooting Steps

1. Check what SillyBunny sends. Open the **Extensions** menu of the message box, select **Inspect Prompts**, then send a message. SillyBunny shows you the full prompt before it goes out.
2. Open **Backend ▸ Editor**. Make sure that the prompts for the character, such as **Char Description**, are on.
3. Open **Backend ▸ Presets** and raise **Context Size (tokens)**, or start a new chat.
4. Open **Backend ▸ Agents** and turn off your agents, then try again.

> **Note:** **Prefer Char. Prompt** and **Prefer Char. Instructions** let the prompts of a card replace the prompts of your preset. You can find them in **Customize ▸ Messages ▸ Character Handling**.

Keep in mind that a model tends to follow examples more closely than descriptions. If your character sounds wrong, try editing its first message and its examples of dialogue to show the voice that you want.
